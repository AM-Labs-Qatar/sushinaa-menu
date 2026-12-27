import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTestDb } from "./helpers/test-db";
import {
  generateCode,
  normalizeCode,
  validateManualCode,
} from "../src/ordering/coupons/code";
import { applyOrderDiscount } from "../src/ordering/coupons/discount";
import { CouponError, type CouponOrder } from "../src/ordering/coupons/types";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LATER = "2026-12-01T00:00:00.000Z";
const NOW = new Date("2026-11-05T12:00:00.000Z");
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

async function releaseHeldViaStatements(
  orderId: string,
  now: Date,
): Promise<boolean> {
  await db.execute({
    sql: `INSERT OR IGNORE INTO orders (id,branch_id,status,payment_method,session_hash,idempotency_key,request_hash,snapshot,total_minor,currency,customer_name,customer_phone,car_plate,created_at,updated_at)
      VALUES (?,'down-town','placed','mock','s',?,'r','{}',100,'QAR','Guest','55551234','Q1',?,?)`,
    args: [orderId, orderId, now.toISOString(), now.toISOString()],
  });
  const batch = await db.batch(
    [
      {
        sql: "UPDATE orders SET updated_at=? WHERE id=?",
        args: [now.toISOString(), orderId],
      },
      ...coupons.releaseCouponStatements(orderId, now.toISOString()),
    ],
    "write",
  );
  return batch[1].rowsAffected === 1;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-coupons-"));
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

test("normalize strips spaces and hyphens and uppercases", () => {
  assert.equal(normalizeCode(" ab cd "), "ABCD");
  assert.equal(normalizeCode("ab-cd"), "ABCD");
  assert.equal(normalizeCode("xxxx-xxxx"), "XXXXXXXX");
  assert.equal(validateManualCode("  welcome-10 "), "WELCOME10");
  assert.equal(validateManualCode("o0il"), "O0IL");
  assert.throws(
    () => validateManualCode("hi"),
    (error) => codeOf(error) === "INVALID_CODE",
  );
  assert.throws(
    () => validateManualCode("bad code!"),
    (error) => codeOf(error) === "INVALID_CODE",
  );
  assert.throws(
    () => validateManualCode("A".repeat(17)),
    (error) => codeOf(error) === "INVALID_CODE",
  );
  assert.equal(validateManualCode("A".repeat(16)), "A".repeat(16));
});

test("generateCode is 8 unambiguous characters shown as XXXX-XXXX", () => {
  for (let n = 0; n < 200; n++) {
    const display = generateCode();
    assert.equal(display.length, 9);
    assert.equal(display[4], "-");
    const body = normalizeCode(display);
    assert.equal(body.length, 8);
    for (const char of body) assert.ok(ALPHABET.includes(char), char);
  }
});

test("percent and amount discounts leave a positive payable total", () => {
  assert.deepEqual(applyOrderDiscount(1000, { kind: "percent", value: 10 }), {
    discountMinor: 100,
    totalMinor: 900,
  });
  assert.deepEqual(applyOrderDiscount(150, { kind: "percent", value: 1 }), {
    discountMinor: 2,
    totalMinor: 148,
  });
  assert.deepEqual(applyOrderDiscount(100, { kind: "percent", value: 99 }), {
    discountMinor: 99,
    totalMinor: 1,
  });
  assert.deepEqual(applyOrderDiscount(1000, { kind: "amount", value: 250 }), {
    discountMinor: 250,
    totalMinor: 750,
  });
  assert.deepEqual(applyOrderDiscount(1000, { kind: "amount", value: 999 }), {
    discountMinor: 999,
    totalMinor: 1,
  });
  assert.throws(
    () => applyOrderDiscount(50, { kind: "percent", value: 99 }),
    (error) => codeOf(error) === "NON_POSITIVE",
  );
  assert.throws(
    () => applyOrderDiscount(1000, { kind: "amount", value: 1000 }),
    (error) => codeOf(error) === "NON_POSITIVE",
  );
  assert.throws(
    () => applyOrderDiscount(1000, { kind: "amount", value: 1001 }),
    (error) => codeOf(error) === "NON_POSITIVE",
  );
  assert.throws(
    () => applyOrderDiscount(0, { kind: "percent", value: 10 }),
    (error) => codeOf(error) === "NON_POSITIVE",
  );
  assert.throws(
    () => applyOrderDiscount(1000, { kind: "percent", value: 100 }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
  assert.throws(
    () => applyOrderDiscount(1000, { kind: "percent", value: 0 }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
  assert.throws(
    () => applyOrderDiscount(1000, { kind: "amount", value: 0 }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
  assert.throws(
    () => applyOrderDiscount(10.5, { kind: "amount", value: 1 }),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
});

test("create stores a normalized code and rejects a missing expiry or a duplicate", async () => {
  const display = generateCode();
  const created = await coupons.createCoupon(
    {
      code: display,
      kind: "percent",
      value: 15,
      expiresAt: "2026-12-01T03:00:00+03:00",
    },
    NOW,
  );
  assert.equal(created.code, normalizeCode(display));
  assert.equal(created.status, "available");
  assert.equal(created.expiresAt, LATER);
  assert.equal(created.kind, "percent");
  assert.equal(created.value, 15);
  await assert.rejects(
    coupons.createCoupon(
      { code: display, kind: "amount", value: 100, expiresAt: LATER },
      NOW,
    ),
    (error) => codeOf(error) === "CONFLICT",
  );
  await assert.rejects(
    coupons.createCoupon(
      { code: "SAVE10", kind: "percent", value: 10, expiresAt: "   " },
      NOW,
    ),
    (error) => codeOf(error) === "EXPIRES_REQUIRED",
  );
  await assert.rejects(
    coupons.createCoupon(
      { code: "SAVE10", kind: "percent", value: 100, expiresAt: LATER },
      NOW,
    ),
    (error) => codeOf(error) === "INVALID_VALUE",
  );
  const listed = await coupons.listCoupons();
  assert.ok(
    listed.some(
      (row) => row.code === created.code && row.status === "available",
    ),
  );
});

test("a second claim loses, the same order can retry, and redeem then release stays burned", async () => {
  await coupons.createCoupon(
    { code: "race-code", kind: "amount", value: 100, expiresAt: LATER },
    NOW,
  );
  const [first, second] = await Promise.allSettled([
    coupons.claimCoupon("RACE-CODE", "order-a", ORDER, NOW),
    coupons.claimCoupon("race code", "order-b", ORDER, NOW),
  ]);
  const won = [first, second].filter((result) => result.status === "fulfilled");
  const lost = [first, second].filter((result) => result.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(
    codeOf(lost[0].status === "rejected" ? lost[0].reason : undefined),
    "UNAVAILABLE",
  );
  const winnerId =
    won[0].status === "fulfilled" ? won[0].value.heldOrderId : "";
  const retry = await coupons.claimCoupon("race-code", winnerId!, ORDER, NOW);
  assert.equal(retry.status, "held");
  assert.equal(retry.heldOrderId, winnerId);
  await assert.rejects(
    coupons.claimCoupon("race-code", "order-c", ORDER, NOW),
    (error) => codeOf(error) === "UNAVAILABLE",
  );

  const redeemed = await coupons.redeemCouponForOrder(winnerId!, NOW);
  assert.equal(redeemed.status, "redeemed");
  assert.equal(redeemed.redeemedOrderId, winnerId);
  assert.equal(redeemed.heldOrderId, null);
  const redeemedAgain = await coupons.redeemCouponForOrder(winnerId!, NOW);
  assert.equal(redeemedAgain.status, "redeemed");
  assert.equal(await releaseHeldViaStatements(winnerId!, NOW), false);
  const still = (await coupons.listCoupons()).find(
    (row) => row.code === "RACECODE",
  );
  assert.equal(still?.status, "redeemed");
});

test("release returns a held code to available and a stale hold can be claimed", async () => {
  await coupons.createCoupon(
    { code: "HOLDME", kind: "amount", value: 100, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("HOLDME", "order-hold", ORDER, NOW);
  assert.equal(await releaseHeldViaStatements("order-hold", NOW), true);
  const released = (await coupons.listCoupons()).find(
    (row) => row.code === "HOLDME",
  );
  assert.equal(released?.status, "available");
  assert.equal(released?.heldOrderId, null);
  assert.equal(await releaseHeldViaStatements("order-hold", NOW), false);
  const next = await coupons.claimCoupon("hold-me", "order-next", ORDER, NOW);
  assert.equal(next.heldOrderId, "order-next");
  assert.equal(await releaseHeldViaStatements("order-next", NOW), true);

  await coupons.claimCoupon("HOLDME", "order-stale", ORDER, NOW);
  const edge = new Date(NOW.getTime() + coupons.HOLD_TTL_MS);
  await assert.rejects(
    coupons.claimCoupon("HOLDME", "order-other", ORDER, edge),
    (error) => codeOf(error) === "UNAVAILABLE",
  );
  const after = new Date(NOW.getTime() + coupons.HOLD_TTL_MS + 1);
  const taken = await coupons.claimCoupon(
    "HOLDME",
    "order-other",
    ORDER,
    after,
  );
  assert.equal(taken.status, "held");
  assert.equal(taken.heldOrderId, "order-other");
  assert.equal(
    await coupons.releaseStaleHolds(
      new Date(after.getTime() + coupons.HOLD_TTL_MS + 1),
    ),
    1,
  );
  const freed = (await coupons.listCoupons()).find(
    (row) => row.code === "HOLDME",
  );
  assert.equal(freed?.status, "available");
});

test("an order cannot hold two codes", async () => {
  await coupons.createCoupon(
    { code: "ONECODE", kind: "amount", value: 50, expiresAt: LATER },
    NOW,
  );
  await coupons.createCoupon(
    { code: "TWOCODE", kind: "amount", value: 50, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("ONECODE", "order-one", ORDER, NOW);
  await assert.rejects(
    coupons.claimCoupon("TWOCODE", "order-one", ORDER, NOW),
    (error) => codeOf(error) === "CONFLICT",
  );
  const second = (await coupons.listCoupons()).find(
    (row) => row.code === "TWOCODE",
  );
  assert.equal(second?.status, "available");
});

test("expired, disabled, and held codes are not usable, and preview does not consume", async () => {
  const at = new Date("2026-11-05T18:00:00.000Z");
  await coupons.createCoupon(
    {
      code: "EXPIRE1",
      kind: "amount",
      value: 100,
      expiresAt: at.toISOString(),
    },
    at,
  );
  await assert.rejects(
    coupons.claimCoupon("EXPIRE1", "order-x", ORDER, at),
    (error) => codeOf(error) === "EXPIRED",
  );
  await assert.rejects(
    coupons.previewCoupon("EXPIRE1", ORDER, at),
    (error) => codeOf(error) === "EXPIRED",
  );

  await coupons.createCoupon(
    { code: "LIVE10", kind: "percent", value: 10, expiresAt: LATER },
    NOW,
  );
  const preview = await coupons.previewCoupon(
    "live-10",
    { ...ORDER, subtotalMinor: 1000 },
    NOW,
  );
  assert.deepEqual(
    {
      discountMinor: preview.discountMinor,
      totalMinor: preview.totalMinor,
      snapshot: preview.snapshot,
    },
    {
      discountMinor: 100,
      totalMinor: 900,
      snapshot: {
        code: "LIVE10",
        kind: "percent",
        value: 10,
        discountMinor: 100,
      },
    },
  );
  assert.equal(preview.coupon.status, "available");

  await coupons.claimCoupon("LIVE10", "order-live", ORDER, NOW);
  await assert.rejects(
    coupons.previewCoupon("LIVE10", { ...ORDER, subtotalMinor: 1000 }, NOW),
    (error) => codeOf(error) === "UNAVAILABLE",
  );
  await releaseHeldViaStatements("order-live", NOW);

  const disabled = await coupons.disableCoupon(preview.coupon.id, NOW);
  assert.equal(disabled.status, "disabled");
  assert.ok(disabled.disabledAt);
  const disabledAgain = await coupons.disableCoupon(preview.coupon.id, NOW);
  assert.equal(disabledAgain.status, "disabled");
  await assert.rejects(
    coupons.claimCoupon("LIVE10", "order-late", ORDER, NOW),
    (error) => codeOf(error) === "UNAVAILABLE",
  );
  await assert.rejects(
    coupons.previewCoupon("LIVE10", ORDER, NOW),
    (error) => codeOf(error) === "UNAVAILABLE",
  );
  await assert.rejects(
    coupons.previewCoupon("MISSING", ORDER, NOW),
    (error) => codeOf(error) === "NOT_FOUND",
  );
});

test("disable refuses a held code", async () => {
  const created = await coupons.createCoupon(
    { code: "KEEPHELD", kind: "amount", value: 100, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("KEEPHELD", "order-keep", ORDER, NOW);
  await assert.rejects(
    coupons.disableCoupon(created.id, NOW),
    (error) => codeOf(error) === "CONFLICT",
  );
  const row = (await coupons.listCoupons()).find(
    (item) => item.code === "KEEPHELD",
  );
  assert.equal(row?.status, "held");
});

const AT = NOW.toISOString();

async function insertOrder(
  id: string,
  method: string,
  patch?: { status?: string; paidAt?: string | null },
) {
  await db.execute({
    sql: `INSERT INTO orders (
      id, branch_id, status, payment_method, paid_at, session_hash, idempotency_key,
      request_hash, snapshot, total_minor, currency, created_at, updated_at
    ) VALUES (?, 'down-town', ?, ?, ?, ?, ?, ?, '{}', 1000, 'QAR', ?, ?)`,
    args: [
      id,
      patch?.status ?? "placed",
      method,
      patch && "paidAt" in patch ? (patch.paidAt ?? null) : null,
      `session-${id}`,
      id,
      id,
      AT,
      AT,
    ],
  });
}

async function insertAttempt(
  orderId: string,
  provider: string,
  status: string,
) {
  await db.execute({
    sql: `INSERT INTO payment_attempts (id, order_id, provider, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
    args: [`attempt-${orderId}`, orderId, provider, status, AT, AT],
  });
}

async function orderOf(id: string) {
  const row = (
    await db.execute({
      sql: "SELECT status, paid_at, closed_at FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  assert.ok(row);
  return row;
}

async function attemptStatus(orderId: string) {
  const row = (
    await db.execute({
      sql: "SELECT status FROM payment_attempts WHERE order_id=?",
      args: [orderId],
    })
  ).rows[0];
  assert.ok(row);
  return String(row.status);
}

test("releaseHeldCoupon frees a held code and cancels its unpaid sadad or mock order", async () => {
  const sadad = await coupons.createCoupon(
    { code: "FREESADAD", kind: "amount", value: 100, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("FREESADAD", "order-sadad-hold", ORDER, NOW);
  await insertOrder("order-sadad-hold", "sadad");
  await insertAttempt("order-sadad-hold", "sadad", "awaiting_payment");

  const released = await coupons.releaseHeldCoupon(sadad.id, NOW);
  assert.equal(released.status, "available");
  assert.equal(released.heldOrderId, null);
  assert.equal(released.heldAt, null);
  const sadadOrder = await orderOf("order-sadad-hold");
  assert.equal(sadadOrder.status, "cancelled");
  assert.equal(sadadOrder.paid_at, null);
  assert.equal(String(sadadOrder.closed_at), AT);
  assert.equal(await attemptStatus("order-sadad-hold"), "cancelled");
  const reclaimed = await coupons.claimCoupon(
    "FREESADAD",
    "order-sadad-next",
    ORDER,
    NOW,
  );
  assert.equal(reclaimed.status, "held");
  assert.equal(reclaimed.heldOrderId, "order-sadad-next");

  const mock = await coupons.createCoupon(
    { code: "FREEMOCK", kind: "percent", value: 10, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("FREEMOCK", "order-mock-hold", ORDER, NOW);
  await insertOrder("order-mock-hold", "mock");
  await insertAttempt("order-mock-hold", "mock", "failed");
  const mockReleased = await coupons.releaseHeldCoupon(mock.id, NOW);
  assert.equal(mockReleased.status, "available");
  assert.equal(mockReleased.heldOrderId, null);
  assert.equal((await orderOf("order-mock-hold")).status, "cancelled");
  assert.equal(await attemptStatus("order-mock-hold"), "failed");

  const leftover = await coupons.createCoupon(
    { code: "GONEHOLD", kind: "amount", value: 25, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("GONEHOLD", "order-already-cancelled", ORDER, NOW);
  await insertOrder("order-already-cancelled", "sadad", {
    status: "cancelled",
  });
  const freed = await coupons.releaseHeldCoupon(leftover.id, NOW);
  assert.equal(freed.status, "available");
  assert.equal(freed.heldOrderId, null);
  assert.equal((await orderOf("order-already-cancelled")).status, "cancelled");
  assert.equal((await orderOf("order-already-cancelled")).closed_at, null);
});

test("releaseHeldCoupon leaves a paid order in place and disable of an available code is unchanged", async () => {
  const paid = await coupons.createCoupon(
    { code: "PAIDHOLD", kind: "amount", value: 100, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("PAIDHOLD", "order-paid-hold", ORDER, NOW);
  await insertOrder("order-paid-hold", "sadad", { status: "paid", paidAt: AT });
  await assert.rejects(
    coupons.releaseHeldCoupon(paid.id, NOW),
    (error) => codeOf(error) === "CONFLICT",
  );
  const paidOrder = await orderOf("order-paid-hold");
  assert.equal(paidOrder.status, "paid");
  assert.equal(paidOrder.paid_at, AT);
  assert.equal(paidOrder.closed_at, null);
  const stillHeld = (await coupons.listCoupons()).find(
    (row) => row.id === paid.id,
  );
  assert.equal(stillHeld?.status, "held");
  assert.equal(stillHeld?.heldOrderId, "order-paid-hold");

  const pickup = await coupons.createCoupon(
    { code: "PICKHOLD", kind: "amount", value: 50, expiresAt: LATER },
    NOW,
  );
  await coupons.claimCoupon("PICKHOLD", "order-pickup-hold", ORDER, NOW);
  await insertOrder("order-pickup-hold", "pay_at_pickup");
  await assert.rejects(
    coupons.releaseHeldCoupon(pickup.id, NOW),
    (error) => codeOf(error) === "CONFLICT",
  );
  assert.equal((await orderOf("order-pickup-hold")).status, "placed");
  assert.equal(
    (await coupons.listCoupons()).find((row) => row.id === pickup.id)?.status,
    "held",
  );

  const open = await coupons.createCoupon(
    { code: "STILLFREE", kind: "amount", value: 50, expiresAt: LATER },
    NOW,
  );
  const disabled = await coupons.disableCoupon(open.id, NOW);
  assert.equal(disabled.status, "disabled");
  assert.ok(disabled.disabledAt);
  await assert.rejects(
    coupons.releaseHeldCoupon(open.id, NOW),
    (error) => codeOf(error) === "CONFLICT",
  );
  assert.equal(
    (await coupons.listCoupons()).find((row) => row.id === open.id)?.status,
    "disabled",
  );
  await assert.rejects(
    coupons.releaseHeldCoupon("missing-coupon", NOW),
    (error) => codeOf(error) === "NOT_FOUND",
  );
});
