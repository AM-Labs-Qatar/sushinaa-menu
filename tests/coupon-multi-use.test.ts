import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { prepareTestDb } from "./helpers/test-db";
import {
  couponListState,
  evaluateCoupon,
} from "../src/ordering/coupons/evaluate";
import { couponFromSearch, couponLink } from "../src/ordering/coupons/link";
import {
  CouponError,
  type Coupon,
  type CouponContext,
  type CouponOrder,
} from "../src/ordering/coupons/types";
import { migrate } from "../scripts/migrate";

const NOW = new Date("2026-11-05T12:00:00.000Z");
const AT = NOW.toISOString();
const ORDER: CouponOrder = {
  subtotalMinor: 10000,
  branchId: "down-town",
  channel: "online",
  customerPhone: null,
};

let dir: string;
let coupons: typeof import("../src/ordering/coupons/repository");
let db: (typeof import("../src/cms/db"))["db"];

function codeOf(error: unknown) {
  assert.ok(error instanceof CouponError);
  return error.code;
}

function multi(
  code: string,
  rules: Omit<
    Parameters<typeof coupons.createCoupon>[0],
    "code" | "kind" | "value" | "expiresAt"
  > & {
    kind?: "percent" | "amount";
    value?: number;
    expiresAt?: string | null;
  } = {},
) {
  return coupons.createCoupon(
    {
      kind: "percent",
      value: 10,
      expiresAt: "2032-01-01T00:00:00.000Z",
      usageMode: "multi",
      ...rules,
      code,
    },
    NOW,
  );
}

async function usesOf(code: string) {
  const row = (
    await db.execute({
      sql: "SELECT uses_count FROM coupons WHERE code=?",
      args: [code],
    })
  ).rows[0];
  return Number(row?.uses_count);
}

async function redemptionState(orderId: string) {
  const row = (
    await db.execute({
      sql: "SELECT state FROM coupon_redemptions WHERE order_id=?",
      args: [orderId],
    })
  ).rows[0];
  return row ? String(row.state) : null;
}

async function insertOrder(
  id: string,
  patch: {
    status?: string;
    paidAt?: string | null;
    voidedAt?: string | null;
  } = {},
) {
  await db.execute({
    sql: `INSERT INTO orders (id, branch_id, status, payment_method, paid_at, voided_at, session_hash, idempotency_key,
      request_hash, snapshot, total_minor, currency, created_at, updated_at)
      VALUES (?, 'down-town', ?, 'mock', ?, ?, ?, ?, ?, '{}', 9000, 'QAR', ?, ?)`,
    args: [
      id,
      patch.status ?? "placed",
      patch.paidAt ?? null,
      patch.voidedAt ?? null,
      `s-${id}`,
      id,
      id,
      AT,
      AT,
    ],
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-coupon-multi-"));
  process.env.CMS_DATABASE_URL = `file:${dir}/coupons.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  coupons = await import("../src/ordering/coupons/repository");
  ({ db } = await import("../src/cms/db"));
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const BASE: Coupon = {
  id: "c1",
  code: "BASE",
  kind: "percent",
  value: 10,
  status: "available",
  usageMode: "multi",
  maxUses: null,
  usesCount: 0,
  onePerCustomer: false,
  minOrderMinor: 0,
  maxDiscountMinor: null,
  branchIds: null,
  channels: "all",
  startsAt: null,
  expiresAt: null,
  pausedAt: null,
  heldOrderId: null,
  heldAt: null,
  redeemedOrderId: null,
  redeemedAt: null,
  orderNumber: null,
  orderStatus: null,
  orderPaymentMethod: null,
  orderPaidAt: null,
  paymentReference: null,
  discountedMinor: 0,
  attributedSalesMinor: 0,
  disabledAt: null,
  createdAt: AT,
  updatedAt: AT,
};
const CONTEXT: CouponContext = {
  subtotalMinor: 10000,
  branchId: "down-town",
  channel: "online",
  now: NOW,
  customerUses: 0,
};

test("the evaluator names why a code does not apply", () => {
  assert.deepEqual(evaluateCoupon(BASE, CONTEXT), {
    kind: "valid",
    discountMinor: 1000,
    totalMinor: 9000,
  });
  assert.deepEqual(
    evaluateCoupon({ ...BASE, maxDiscountMinor: 500 }, CONTEXT),
    { kind: "valid", discountMinor: 500, totalMinor: 9500 },
  );
  assert.deepEqual(
    evaluateCoupon({ ...BASE, maxDiscountMinor: 5000 }, CONTEXT),
    { kind: "valid", discountMinor: 1000, totalMinor: 9000 },
  );
  assert.deepEqual(evaluateCoupon({ ...BASE, minOrderMinor: 12500 }, CONTEXT), {
    kind: "min_order_not_met",
    shortfallMinor: 2500,
  });
  assert.deepEqual(
    evaluateCoupon({ ...BASE, startsAt: "2026-11-06T00:00:00.000Z" }, CONTEXT),
    { kind: "not_started", startsAt: "2026-11-06T00:00:00.000Z" },
  );
  assert.deepEqual(evaluateCoupon({ ...BASE, expiresAt: AT }, CONTEXT), {
    kind: "expired",
  });
  assert.deepEqual(
    evaluateCoupon({ ...BASE, maxUses: 3, usesCount: 3 }, CONTEXT),
    { kind: "usage_limit_reached" },
  );
  assert.deepEqual(
    evaluateCoupon(
      { ...BASE, onePerCustomer: true },
      { ...CONTEXT, customerUses: 1 },
    ),
    { kind: "already_used_by_customer" },
  );
  assert.deepEqual(
    evaluateCoupon({ ...BASE, branchIds: ["al-thumama"] }, CONTEXT),
    { kind: "branch_not_eligible" },
  );
  assert.deepEqual(evaluateCoupon({ ...BASE, channels: "pos" }, CONTEXT), {
    kind: "channel_not_eligible",
  });
  assert.deepEqual(
    evaluateCoupon({ ...BASE, channels: "pos" }, { ...CONTEXT, channel: "pos" })
      .kind,
    "valid",
  );
  assert.deepEqual(evaluateCoupon({ ...BASE, pausedAt: AT }, CONTEXT), {
    kind: "paused",
  });
  assert.deepEqual(evaluateCoupon(null, CONTEXT), { kind: "not_found" });
  assert.deepEqual(
    evaluateCoupon({ ...BASE, kind: "amount", value: 10000 }, CONTEXT),
    { kind: "non_positive" },
  );
  assert.deepEqual(
    evaluateCoupon({ ...BASE, usageMode: "single", status: "held" }, CONTEXT),
    { kind: "unavailable" },
  );
});

test("the admin list state follows pause, schedule, limit and end date", () => {
  assert.equal(couponListState(BASE, NOW), "active");
  assert.equal(
    couponListState({ ...BASE, startsAt: "2026-11-06T00:00:00.000Z" }, NOW),
    "scheduled",
  );
  assert.equal(couponListState({ ...BASE, pausedAt: AT }, NOW), "paused");
  assert.equal(
    couponListState({ ...BASE, maxUses: 2, usesCount: 2 }, NOW),
    "exhausted",
  );
  assert.equal(couponListState({ ...BASE, expiresAt: AT }, NOW), "expired");
  assert.equal(
    couponListState({ ...BASE, usageMode: "single", status: "redeemed" }, NOW),
    "exhausted",
  );
});

test("a shared link carries a normalised code", () => {
  assert.equal(
    couponLink("SUMMER10"),
    "https://order.sushinaa.qa/?coupon=SUMMER10",
  );
  assert.equal(couponFromSearch("?coupon=summer-10"), "SUMMER10");
  assert.equal(couponFromSearch("?coupon=x"), null);
  assert.equal(couponFromSearch("?other=1"), null);
});

test("create refuses a missing end date, and an unlimited multi-use code still serves many orders until that end", async () => {
  await assert.rejects(
    coupons.createCoupon(
      {
        code: "NOEND",
        kind: "percent",
        value: 10,
        usageMode: "multi",
        expiresAt: null,
      },
      NOW,
    ),
    (error) => codeOf(error) === "EXPIRES_REQUIRED",
  );
  const created = await multi("EVERYONE");
  assert.equal(created.expiresAt, "2032-01-01T00:00:00.000Z");
  assert.equal(created.maxUses, null);
  for (const orderId of ["ever-1", "ever-2", "ever-3"]) {
    const held = await coupons.claimCoupon("every-one", orderId, ORDER, NOW);
    assert.equal(held.status, "available");
  }
  const again = await coupons.claimCoupon("EVERYONE", "ever-1", ORDER, NOW);
  assert.equal(again.usesCount, 3);
  assert.equal(await usesOf("EVERYONE"), 3);
  assert.equal(await redemptionState("ever-2"), "held");
  const far = new Date("2031-01-01T00:00:00.000Z");
  assert.equal(
    (await coupons.previewCoupon("EVERYONE", ORDER, far)).discountMinor,
    1000,
  );
});

test("concurrent claims never pass max_uses", async () => {
  await multi("ONLYTWO", { maxUses: 2 });
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, (_, index) =>
      coupons.claimCoupon("ONLYTWO", `two-${index}`, ORDER, NOW),
    ),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    2,
  );
  for (const result of results) {
    if (result.status === "rejected")
      assert.equal(codeOf(result.reason), "USAGE_LIMIT_REACHED");
  }
  assert.equal(await usesOf("ONLYTWO"), 2);
  await assert.rejects(
    coupons.previewCoupon("ONLYTWO", ORDER, NOW),
    (error) => codeOf(error) === "USAGE_LIMIT_REACHED",
  );
});

test("one use per customer is checked against held and redeemed uses of the same phone", async () => {
  await multi("ONEEACH", { onePerCustomer: true });
  const ali = { ...ORDER, customerPhone: "97455551234" };
  await coupons.claimCoupon("ONEEACH", "each-1", ali, NOW);
  await assert.rejects(
    coupons.claimCoupon("ONEEACH", "each-2", ali, NOW),
    (error) => codeOf(error) === "ALREADY_USED_BY_CUSTOMER",
  );
  await assert.rejects(
    coupons.previewCoupon("ONEEACH", ali, NOW),
    (error) => codeOf(error) === "ALREADY_USED_BY_CUSTOMER",
  );
  await coupons.claimCoupon(
    "ONEEACH",
    "each-3",
    { ...ORDER, customerPhone: "97466661234" },
    NOW,
  );
  await insertOrder("each-1", { status: "cancelled" });
  await db.execute(coupons.releaseRedemptionStatement("each-1", AT));
  await coupons.claimCoupon("ONEEACH", "each-4", ali, NOW);
  assert.equal(await usesOf("ONEEACH"), 2);
});

test("minimum order, cap, start date, branch and channel rules reach the preview with their detail", async () => {
  await multi("BIGBASKET", { minOrderMinor: 15000 });
  await assert.rejects(
    coupons.previewCoupon("BIGBASKET", ORDER, NOW),
    (error) => {
      assert.equal(codeOf(error), "MIN_ORDER_NOT_MET");
      assert.deepEqual((error as CouponError).detail, { shortfallMinor: 5000 });
      return true;
    },
  );
  await multi("CAPPED", { value: 50, maxDiscountMinor: 2000 });
  assert.equal(
    (await coupons.previewCoupon("CAPPED", ORDER, NOW)).discountMinor,
    2000,
  );
  await multi("LATER", { startsAt: "2026-11-06T00:00:00.000Z" });
  await assert.rejects(coupons.previewCoupon("LATER", ORDER, NOW), (error) => {
    assert.equal(codeOf(error), "NOT_STARTED");
    assert.deepEqual((error as CouponError).detail, {
      startsAt: "2026-11-06T00:00:00.000Z",
    });
    return true;
  });
  assert.equal(
    (
      await coupons.previewCoupon(
        "LATER",
        ORDER,
        new Date("2026-11-06T00:00:00.000Z"),
      )
    ).discountMinor,
    1000,
  );
  await multi("THUMAMA", { branchIds: ["al-thumama"] });
  await assert.rejects(
    coupons.previewCoupon("THUMAMA", ORDER, NOW),
    (error) => codeOf(error) === "BRANCH_NOT_ELIGIBLE",
  );
  assert.equal(
    (
      await coupons.previewCoupon(
        "THUMAMA",
        { ...ORDER, branchId: "al-thumama" },
        NOW,
      )
    ).discountMinor,
    1000,
  );
  await multi("COUNTER", { channels: "pos" });
  await assert.rejects(
    coupons.previewCoupon("COUNTER", ORDER, NOW),
    (error) => codeOf(error) === "CHANNEL_NOT_ELIGIBLE",
  );
  assert.equal(
    (await coupons.previewCoupon("COUNTER", { ...ORDER, channel: "pos" }, NOW))
      .discountMinor,
    1000,
  );
  await assert.rejects(
    multi("BADCAP", { kind: "amount", value: 500, maxUses: 0 }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
  await assert.rejects(
    multi("BACKWARD", {
      startsAt: "2026-12-01T00:00:00.000Z",
      expiresAt: "2026-11-30T00:00:00.000Z",
    }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
});

test("releasing a hold gives its use back once, and paid orders keep their redemption", async () => {
  await multi("GIVEBACK", { maxUses: 1 });
  await coupons.claimCoupon("GIVEBACK", "give-1", ORDER, NOW);
  await insertOrder("give-1", { voidedAt: AT });
  await db.execute(coupons.releaseRedemptionStatement("give-1", AT));
  await db.execute(coupons.releaseRedemptionStatement("give-1", AT));
  assert.equal(await redemptionState("give-1"), "released");
  assert.equal(await usesOf("GIVEBACK"), 0);

  await coupons.claimCoupon("GIVEBACK", "give-2", ORDER, NOW);
  await insertOrder("give-2", { status: "paid", paidAt: AT });
  await db.batch(coupons.redeemHeldCouponStatements("give-2", AT), "write");
  await db.execute({
    sql: "UPDATE orders SET voided_at=? WHERE id=?",
    args: [AT, "give-2"],
  });
  await db.execute(coupons.releaseRedemptionStatement("give-2", AT));
  assert.equal(await redemptionState("give-2"), "redeemed");
  assert.equal(await usesOf("GIVEBACK"), 1);
});

test("a hold expires after two hours, and a payment that lands later still counts", async () => {
  await multi("TWOHOURS", { maxUses: 1 });
  await coupons.claimCoupon("TWOHOURS", "slow-1", ORDER, NOW);
  const later = new Date(NOW.getTime() + coupons.HOLD_TTL_MS + 1);
  await coupons.claimCoupon("TWOHOURS", "slow-2", ORDER, later);
  assert.equal(await redemptionState("slow-1"), "released");
  assert.equal(await usesOf("TWOHOURS"), 1);
  await insertOrder("slow-1", { status: "paid", paidAt: later.toISOString() });
  await db.batch(
    coupons.redeemHeldCouponStatements("slow-1", later.toISOString()),
    "write",
  );
  assert.equal(await redemptionState("slow-1"), "redeemed");
  assert.equal(await usesOf("TWOHOURS"), 2);
});

test("pause and resume, safe edits, and the list totals", async () => {
  const created = await multi("PAUSEME", { maxUses: 5 });
  const paused = await coupons.setCouponPaused(created.id, true, NOW);
  assert.ok(paused.pausedAt);
  await assert.rejects(
    coupons.previewCoupon("PAUSEME", ORDER, NOW),
    (error) => codeOf(error) === "PAUSED",
  );
  await assert.rejects(
    coupons.claimCoupon("PAUSEME", "pause-1", ORDER, NOW),
    (error) => codeOf(error) === "PAUSED",
  );
  const resumed = await coupons.setCouponPaused(created.id, false, NOW);
  assert.equal(resumed.pausedAt, null);
  await coupons.claimCoupon("PAUSEME", "pause-1", ORDER, NOW);

  const edited = await coupons.editCoupon(
    created.id,
    {
      maxUses: 10,
      minOrderMinor: 2000,
      maxDiscountMinor: 700,
      branchIds: ["down-town"],
      channels: "online",
      onePerCustomer: true,
      expiresAt: "2027-01-01T00:00:00.000Z",
    },
    NOW,
  );
  assert.deepEqual(
    [
      edited.kind,
      edited.value,
      edited.code,
      edited.usesCount,
      edited.maxUses,
      edited.minOrderMinor,
      edited.maxDiscountMinor,
      edited.branchIds,
      edited.channels,
      edited.onePerCustomer,
      edited.expiresAt,
    ],
    [
      "percent",
      10,
      "PAUSEME",
      1,
      10,
      2000,
      700,
      ["down-town"],
      "online",
      true,
      "2027-01-01T00:00:00.000Z",
    ],
  );
  await assert.rejects(
    coupons.editCoupon(created.id, { expiresAt: null }, NOW),
    (error) => codeOf(error) === "EXPIRES_REQUIRED",
  );
  const amount = await multi("FLATFIVE", { kind: "amount", value: 500 });
  await assert.rejects(
    coupons.editCoupon(amount.id, { maxDiscountMinor: 100 }, NOW),
    (error) => codeOf(error) === "INVALID_VALUE",
  );

  await insertOrder("pause-1", { status: "paid", paidAt: AT });
  await db.batch(coupons.redeemHeldCouponStatements("pause-1", AT), "write");
  const listed = (await coupons.listCoupons()).find(
    (row) => row.code === "PAUSEME",
  );
  assert.equal(listed?.discountedMinor, 1000);
  assert.equal(listed?.attributedSalesMinor, 9000);
});

test("migration 0035 keeps single-use codes and their expiry", async () => {
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  const files = readdirSync("db/migrations")
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files.filter((file) => file < "0035"))
    copyFileSync(join("db/migrations", name), join(migrations, name));
  const url = `file:${dir}/legacy.db`;
  await migrate(url, undefined, { appEnv: "local", migrationsDir: migrations });
  const legacy = createClient({ url });
  await legacy.execute({
    sql: `INSERT INTO coupons (id, code, kind, value, expires_at, status, held_order_id, held_at, created_at, updated_at)
      VALUES ('legacy', 'OLDONE', 'amount', 500, '2027-01-01T00:00:00.000Z', 'held', 'order-old', ?, ?, ?)`,
    args: [AT, AT, AT],
  });
  legacy.close();
  for (const name of files.filter((file) => file >= "0035"))
    copyFileSync(join("db/migrations", name), join(migrations, name));
  await migrate(url, undefined, { appEnv: "local", migrationsDir: migrations });
  const client = createClient({ url });
  const row = (await client.execute("SELECT * FROM coupons WHERE id='legacy'"))
    .rows[0];
  assert.deepEqual(
    [
      row.code,
      row.expires_at,
      row.status,
      row.held_order_id,
      row.usage_mode,
      row.uses_count,
      row.max_uses,
      row.channels,
    ],
    [
      "OLDONE",
      "2027-01-01T00:00:00.000Z",
      "held",
      "order-old",
      "single",
      0,
      null,
      "all",
    ],
  );
  const nullable = (
    await client.execute(
      "SELECT \"notnull\" FROM pragma_table_info('coupons') WHERE name='expires_at'",
    )
  ).rows[0];
  assert.equal(Number(nullable.notnull), 0);
  client.close();
});
